declare module 'jsdom' {
  export class JSDOM {
    public window: { DOMParser: typeof DOMParser; close: () => void }
  }
}
