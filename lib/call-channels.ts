/** Lets whoever answers a call be heard and seen.
 *
 * An offer brings channels of its own. The browser never matches them with the ones prepared through
 * addTransceiver, it adds new ones that only receive, so the answer has to send through those instead. */
export async function sendThroughOffer(pc: RTCPeerConnection, kind: "audio" | "video", prepared: RTCRtpSender, track: MediaStreamTrack | null): Promise<RTCRtpSender> {
  const offered = pc.getTransceivers().find(channel => channel.mid !== null && channel.receiver.track.kind === kind)
  if (!offered || offered.sender === prepared) return prepared
  offered.direction = "sendrecv"
  await offered.sender.replaceTrack(track)
  pc.getTransceivers().find(channel => channel.sender === prepared)?.stop()
  return offered.sender
}
