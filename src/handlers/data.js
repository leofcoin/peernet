import { protoFor } from './../utils/utils.js'

const dataHandler = async (message) => {
  if (!message) return

  try {
    const { data, id, from, peer } = message
    if (!peer || globalThis.peernet?.connections?.[from] !== peer) return
    const proto = await protoFor(data)
    await peernet._protoHandler({ id, proto }, peer, from)
  } catch (error) {
    console.error('Rejected malformed Peernet message')
  }
}

export default dataHandler
