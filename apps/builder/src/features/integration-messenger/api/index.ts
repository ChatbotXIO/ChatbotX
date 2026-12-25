import { integrationMessengerCoexistAPIs } from "./coexist"
import { integrationMessengerConnectAPIs } from "./connect"
import { integrationMessengerSystemUserAPIs } from "./system-user-private"

export const integrationMessengerAPIs = {
  ...integrationMessengerCoexistAPIs,
  ...integrationMessengerConnectAPIs,
  ...integrationMessengerSystemUserAPIs,
}
