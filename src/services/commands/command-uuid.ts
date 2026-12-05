import { Crypto } from 'effect'

export const commandUuid = Crypto.Crypto.use((service) => service.randomUUIDv4())
