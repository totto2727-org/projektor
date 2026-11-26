/** Share one initialization attempt and keep its result until the fixture host exits. */
export class FixtureInitialization<T> {
  private attempt?: Promise<T>

  public async run(start: () => Promise<T>): Promise<T> {
    this.attempt ??= start()
    const { attempt } = this
    try {
      return await attempt
    } catch (error) {
      if (this.attempt === attempt) {
        delete this.attempt
      }
      throw error
    }
  }
}
