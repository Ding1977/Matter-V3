import test from 'node:test'
import assert from 'node:assert/strict'
import { outcomeFromError, outcomeFromReceipt, validatedStoredEvidence, retryableDeliveryCode } from '../src/protocol/delivery-outcome.ts'
import { DeliveryConnectionError, DeliveryUncertainError } from '../src/protocol/delivery-errors.ts'
const frozen: [string, string, string] = ['one@example.com', 'two@example.com', 'three@example.com']

test('receipts must be an exact, complete, canonical partition of the frozen envelope', () => {
  const sent = outcomeFromReceipt(frozen, { accepted: [...frozen], rejected: [] })
  assert.equal(sent.kind, 'sent')
  assert.deepEqual(sent.results.map(r => r.status), ['accepted', 'accepted', 'accepted'])
  const partial = outcomeFromReceipt(frozen, { accepted: [frozen[0], frozen[2]], rejected: [frozen[1]] })
  assert.equal(partial.kind, 'partial')
  assert.deepEqual(partial.results, [{ address: frozen[0], status: 'accepted' }, { address: frozen[1], status: 'rejected' }, { address: frozen[2], status: 'accepted' }])
  const nullProto = Object.assign(Object.create(null) as object, { accepted: [...frozen], rejected: [] })
  assert.equal(outcomeFromReceipt(frozen, nullProto).kind, 'sent')
  let receiptIndex = 0
  for (const incoming of [
    null, undefined, 'ok', true, [], {}, { accepted: frozen }, { accepted: frozen, rejected: [], extra: true },
    { accepted: frozen, get rejected() { throw new Error('secret-server-text') } },
    { accepted: [frozen[0], frozen[1], frozen[2], frozen[0]], rejected: [] }, { accepted: frozen, rejected: [frozen[0]!] },
    { accepted: [frozen[1], frozen[0], frozen[2]], rejected: [] }, { accepted: frozen.slice(0, 2), rejected: [] },
    { accepted: [], rejected: [...frozen] }, { accepted: [], rejected: [] }, { accepted: frozen.slice(1), rejected: [frozen[0], frozen[1]] },
    { accepted: [...frozen], rejected: [frozen[0], frozen[0]] }, { accepted: [frozen[0]], rejected: [frozen[1], frozen[2], frozen[2]] },
    { accepted: new Array(3), rejected: [] }, { accepted: [frozen[0], 7, frozen[2]], rejected: [] },
    { accepted: ['somebody@example.com'], rejected: [] }, { accepted: frozen.map(x => x.toUpperCase()), rejected: [] },
  ]) {
    const out = outcomeFromReceipt(frozen, incoming)
    receiptIndex += 1
    assert.equal(out.kind, 'unknown', `receipt case ${receiptIndex}`)
    if (out.kind === 'unknown') {
      assert.equal(out.evidence, false)
      assert.deepEqual(out.results, frozen.map(address => ({ address, status: 'uncertain' })))
    }
  }
})

test('throwing proxy receipts, non-enumerable entries, accessors, and invalid envelopes yield no evidence', () => {
  const hostile: unknown = new Proxy({ accepted: [...frozen], rejected: [] }, { get() { throw new Error('secret-server-text') }, ownKeys() { throw new Error('secret-server-text') }, getPrototypeOf() { throw new Error('secret-server-text') }, getOwnPropertyDescriptor() { throw new Error('secret-server-text') } })
  for (const bad of [hostile, { accepted: Promise.resolve({ accepted: frozen, rejected: [] }), rejected: [] } as unknown]) {
    const out = outcomeFromReceipt(frozen, bad)
    assert.equal(out.kind, 'unknown')
    if (out.kind === 'unknown') { assert.equal(out.evidence, false); assert.equal(JSON.stringify(out).includes('secret-server-text'), false) }
  }
  const sparse = new Array(frozen.length); sparse[0] = frozen[0]
  const hidden = { accepted: [frozen[0]], rejected: [] }
  Object.defineProperty(hidden.rejected, '0', { value: 'two@example.com', enumerable: false })
  Object.defineProperty(hidden.accepted, 'length', { value: 2 })
  for (const bad of [hostile, sparse, hidden, { accepted: Object.defineProperty([frozen[0]], '0', { get() { throw new Error('read-secret') } }), rejected: [] }]) {
    assert.equal(outcomeFromReceipt(frozen, bad).kind, 'unknown')
  }
  for (const envelope of [[], ['a@example.com', 'a@example.com'], ['a@example.com', 42], [excludeGetter()], new Array(2), null]) {
    const out = outcomeFromReceipt(envelope, { accepted: [...frozen], rejected: [] })
    assert.equal(out.kind, 'unknown')
    if (out.kind === 'unknown') { assert.equal(out.evidence, false); assert.deepEqual(out.results, []) }
  }
})
function excludeGetter(): string { let reads = 0; return Object.defineProperty({}, 'x', { get() { reads += 1; throw new Error('secret') } }) as unknown as string }

test('only proven pre-acceptance typed failures are failed; ambiguous failures never claim not_sent', () => {
  for (const code of ['network', 'authentication', 'connection', 'rate_limited'] as const) {
    const error = new DeliveryConnectionError(code, 'raw smtp 535 top-secret')
    const out = outcomeFromError(frozen, error)
    assert.equal(out.kind, 'failed')
    if (out.kind === 'failed') {
      assert.equal(out.code, code)
      assert.deepEqual(out.results, frozen.map(address => ({ address, status: 'not_sent' })))
      assert.equal(JSON.stringify(out).includes('535'), false)
      assert.equal(JSON.stringify(out).includes('top-secret'), false)
    }
  }
  assert.equal(retryableDeliveryCode('network'), true)
  assert.equal(retryableDeliveryCode('authentication'), true)
  for (const code of ['connection', 'rate_limited', 'rejected', null, undefined, 'netwerk', '']) assert.equal(retryableDeliveryCode(code as string), false)
  // No malformed or forged failures are treated as proven failure.
  let errorIndex = 0
  for (const bad of [new DeliveryConnectionError('rejected'), Object.assign(new DeliveryConnectionError('network'), { code: 'rejected' }), Object.assign(new DeliveryConnectionError('network'), { code: 'not-real' }), Object.assign(new DeliveryConnectionError('network'), { code: undefined }), Object.assign(new DeliveryConnectionError('network'), { code: getter('network') }), new Error('network'), Object.freeze(Object.assign(new Error('x'), { name: 'DeliveryConnectionError', code: 'network' }))]) {
    const out = outcomeFromError(frozen, bad)
    errorIndex += 1
    const badDesc = Object.getOwnPropertyDescriptor(bad, 'code')
    if (!(bad instanceof DeliveryConnectionError) || !badDesc || !('value' in badDesc) || !['network', 'authentication', 'connection', 'rejected', 'rate_limited'].includes(badDesc.value)) assert.equal(out.kind, 'unexpected')
    else assert.equal(out.kind, 'unknown', `error case ${errorIndex}: ${bad.name}: ${JSON.stringify(Object.getOwnPropertyDescriptor(bad, 'code'))}`)
    if (out.kind === 'unknown') assert.ok(out.evidence === false && out.results.every(r => r.status === 'uncertain'))
  }
  for (const error of [new Error('raw-server-text'), 'network', null, { name: 'DeliveryUncertainError', rejected: [frozen[0]!] }, new DeliveryConnectionError('network', 'x')]) {
    if (error instanceof DeliveryConnectionError) continue
    const out = outcomeFromError(frozen, error)
    assert.equal(out.kind, 'unexpected')
    if (out.kind === 'unexpected') assert.equal(out.error, error)
  }
})
function getter(value: unknown) { return { get code() { throw new Error('secret') }, value } }

test('all-refused RCPT receipts must be explicitly complete; partial refusals before body may retain only that subset', () => {
  const refused = new DeliveryConnectionError('rejected', 'raw 550 secret')
  refused.receipt = { accepted: [], rejected: [...frozen] }
  const all = outcomeFromError(frozen, refused)
  assert.equal(all.kind, 'failed')
  if (all.kind === 'failed') assert.deepEqual(all.results, frozen.map(address => ({ address, status: 'rejected' })))
  refused.receipt = { accepted: [], rejected: [frozen[0], frozen[2]] }
  assert.equal(outcomeFromError(frozen, refused).kind, 'unknown')
  refused.receipt = { accepted: [], rejected: [frozen[0], frozen[0], frozen[1], frozen[1], frozen[2]] }
  assert.equal(outcomeFromError(frozen, refused).kind, 'unknown')
  for (const p of [new DeliveryUncertainError('after 354 top-secret'), new DeliveryUncertainError('after 354 top-secret', []), new DeliveryUncertainError('after 354 top-secret', [...frozen]), new DeliveryUncertainError('after 354 top-secret', [frozen[0], frozen[0]]), new DeliveryUncertainError('after 354 top-secret', ['someone@example.com'])]) {
    const out = outcomeFromError(frozen, p)
    assert.equal(out.kind, 'unknown')
    if (out.kind === 'unknown') { assert.equal(out.evidence, false); assert.ok(out.results.every(x => x.status === 'uncertain')); assert.equal(JSON.stringify(out).includes('top-secret'), false) }
  }
  const partial = new DeliveryUncertainError('body failed', [frozen[1]])
  const unknown = outcomeFromError(frozen, partial)
  assert.equal(unknown.kind, 'unknown')
  if (unknown.kind === 'unknown') {
    assert.equal(unknown.evidence, true)
    assert.deepEqual(unknown.results, [{ address: frozen[0], status: 'uncertain' }, { address: frozen[1], status: 'rejected' }, { address: frozen[2], status: 'uncertain' }])
  }
  assert.equal(outcomeFromError(frozen, Object.create(DeliveryUncertainError.prototype)).kind, 'unknown')
})

test('stored evidence is revalidated and corrupt or legacy rows never become verified', () => {
  const good = JSON.stringify(frozen.map(address => ({ address, status: 'accepted' })))
  assert.equal(validatedStoredEvidence('sent', frozen, good, 'smtp', 1).length, 3)
  for (const source of ['owner', 'legacy', null, 'SMTP'])
    assert.deepEqual(validatedStoredEvidence('sent', frozen, good, source, 1), [])
  for (const version of [0, '1', true, null]) assert.deepEqual(validatedStoredEvidence('sent', frozen, good, 'smtp', version), [])
  for (const raw of ['not-json', '[]', '{}', JSON.stringify([{ address: frozen[0], status: 'accepted' }]), JSON.stringify(frozen.map(address => ({ address, status: 'accepted', raw: 'leak' }))), JSON.stringify(frozen.map(address => ({ address: address === frozen[1] ? frozen[0] : address, status: 'accepted' }))), JSON.stringify(frozen.map(address => ({ address, status: 'uncertain' })))])
    assert.deepEqual(validatedStoredEvidence('sent', frozen, raw, 'smtp', 1), [])
  const partial = JSON.stringify([{ address: frozen[0], status: 'accepted' }, { address: frozen[1], status: 'rejected' }, { address: frozen[2], status: 'rejected' }])
  assert.equal(validatedStoredEvidence('partial', frozen, partial, 'smtp', 1).length, 3)
  assert.deepEqual(validatedStoredEvidence('sent', frozen, partial, 'smtp', 1), [])
  assert.deepEqual(validatedStoredEvidence('failed', frozen, partial, 'smtp', 1), [])
  const unsure = JSON.stringify([{ address: frozen[0], status: 'rejected' }, { address: frozen[1], status: 'uncertain' }, { address: frozen[2], status: 'uncertain' }])
  assert.equal(validatedStoredEvidence('unknown', frozen, unsure, 'smtp', 1).length, 3)
  const manual = JSON.stringify(frozen.map(address => ({ address, status: 'uncertain' })))
  assert.equal(validatedStoredEvidence('unknown', frozen, manual, 'smtp', 1).length, 3, 'owner-placeholder shape alone is not sufficient; provenance is checked separately')
  assert.equal(validatedStoredEvidence('sent', frozen, manual, 'owner', 1).length, 3)
  assert.equal(validatedStoredEvidence('failed', frozen, manual, 'owner', 1).length, 3)
  assert.deepEqual(validatedStoredEvidence('unknown', frozen, manual, 'owner', 1), [])
})
