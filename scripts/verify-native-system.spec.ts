import { describe, expect, it } from 'vitest'
import { binaryFormat, checkNativeRun } from './verify-native-system.ts'

function head(...bytes: number[]): Uint8Array {
  return new Uint8Array([...bytes, 0, 0, 0, 0])
}

describe('verify-native-system', () => {
  it('recognizes ELF', () => {
    expect(binaryFormat(head(0x7f, 0x45, 0x4c, 0x46))).toBe('elf')
  })

  it('recognizes 64-bit Mach-O', () => {
    expect(binaryFormat(head(0xcf, 0xfa, 0xed, 0xfe))).toBe('macho')
  })

  it('recognizes PE', () => {
    expect(binaryFormat(head(0x4d, 0x5a))).toBe('pe')
  })

  it('rejects unknown formats', () => {
    expect(binaryFormat(head(0x23, 0x21))).toBeNull()
  })

  it('accepts the expected marker', () => {
    expect(checkNativeRun('dsh-native:ok\n')).toEqual([])
  })

  it('rejects wrong or empty output', () => {
    expect(checkNativeRun('nope\n')[0]).toContain('expected dsh-native:ok')
    expect(checkNativeRun('')[0]).toContain('expected dsh-native:ok')
  })
})
