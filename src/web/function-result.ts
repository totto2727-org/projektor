type ActionFailure<Status extends number, Message extends string> = Readonly<{
  ok: false
  status: Status
  message: Message
}>

/** Serializable domain-operation outcomes shared by ServerFns and their callers. */
// oxlint-disable-next-line rules/no-readonly -- Explicit fields let unwrapResult infer the payload from Wiki ServerFn unions.
export type ActionResult<T> = { readonly ok: true; readonly value: T } | ActionFailure<number, string>

export const actionFailure = function actionFailure<Status extends number, Message extends string>(
  status: Status,
  message: Message,
): ActionFailure<Status, Message> {
  return { ok: false, status, message }
}
