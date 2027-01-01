/* The part of a real RTCPeerConnection that decides who can be heard: an offer never takes the
 * channels prepared with addTransceiver, it brings its own, and those only receive until told otherwise. */
exports.PeerChannels = class PeerChannels {
  constructor() { this.channels = [] }
  get senders() { return this.channels.map(channel => channel.sender) }
  getTransceivers() { return [...this.channels] }
  addTransceiver(track, init) { return this.#channel(track?.kind ?? track, track?.kind ? track : null, init?.direction ?? 'sendrecv', null) }
  takeOffer(kinds = ['audio', 'video']) {
    for (const kind of kinds) if (!this.channels.some(channel => channel.mid !== null && channel.receiver.track.kind === kind)) this.#channel(kind, null, 'recvonly', kind)
  }
  /** What the other side would receive from us. */
  sends(kind) { return this.channels.find(channel => channel.mid === kind && channel.direction === 'sendrecv')?.sender.track ?? null }
  #channel(kind, track, direction, mid) {
    const channel = { mid, direction, receiver: { track: { kind } }, sender: { track, async replaceTrack(next) { this.track = next } }, stop: () => { this.channels = this.channels.filter(item => item !== channel) } }
    this.channels.push(channel)
    return channel
  }
}
