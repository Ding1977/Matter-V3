/**
 * One FIFO mutation queue shared by the Bot and Activity services so that
 * optimistic-lock and global-revision updates run one at a time.
 */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve()

  /**
   * Run one operation after every previously queued operation settles.
   * @param operation - serialized work.
   * @returns the operation result.
   */
  async run<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.tail
    let release!: () => void
    const current = new Promise<void>((resolve) => { release = resolve })
    this.tail = previous.then(() => current, () => current)
    await previous.catch(() => undefined)
    try {
      return await operation()
    } finally {
      release()
    }
  }
}
