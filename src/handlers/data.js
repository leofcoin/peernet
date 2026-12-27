import { protoFor } from './../utils/utils.js'

const dataHandler = async (message) => {
  if (!message) return

  try {
    const { data, id, from, peer } = message
    const proto = await protoFor(data)
    // A decoded frame from an old authenticated connection must not be
    // rebound to a replacement peer/session after reconnect.
    if (peer?.transportSecurity?.profile === 'native-pinned-pq-tls-v1') {
      if (peernet.connections[from] !== peer || !peer.connected) return
      await peernet._protoHandler({ id, proto }, peer, from)
    } else await peernet._protoHandler({ id, proto }, peernet.connections[from] || peer, from)
  } catch (error) {
    console.error(error)
  }
}

export default dataHandler
