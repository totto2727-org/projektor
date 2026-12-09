declare module '@totto2727/reylo-sqlite/tooling' {
  export type MapperDiagnostic = Readonly<{
    code: number
    length: number
    messageText: string
    start: number
  }>

  export type MapperHandlers = Readonly<{
    closeProject: (params: Readonly<{ projectHandle: string }>) => Promise<unknown>
    openProject: (
      params: Readonly<{ configFileName: string; currentDirectory: string; projectHandle: string }>,
    ) => Promise<unknown>
    transform: (
      params: Readonly<{ content: string; fileName: string; projectHandle: string }>,
    ) => Promise<Readonly<{ diagnostics: MapperDiagnostic[]; text: string }>>
  }>

  const tooling: Readonly<{
    mapperHandlers: () => MapperHandlers
    releaseConnections: () => Promise<void>
  }>

  export default tooling
}
