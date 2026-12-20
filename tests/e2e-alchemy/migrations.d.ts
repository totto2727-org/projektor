declare module 'virtual:fixture-migrations' {
  type Migration = Readonly<{
    name: string
    queries: string[]
    hash: string
  }>

  const migrations: Migration[]
  export default migrations
}
