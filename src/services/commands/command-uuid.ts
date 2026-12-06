import { SecureRandom } from 'effect/crypto'

export const commandUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4())
