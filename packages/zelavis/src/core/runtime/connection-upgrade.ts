/**
 * A visitor's wish to turn its HTTP connection into a WebSocket, as a request fact.
 *
 * The listener that owns the connection attaches this to the `Request` it dispatches, so a WebSocket takes the same way
 * through the runtime as any other request: host guards, Project admission and header policy decide first, and only the
 * route that forwards to a hosted application uses it. A route that ignores it answers the handshake as an ordinary
 * request, which is how a client learns that no WebSocket is served there. Like the caller's address, it is held beside
 * the `Request`, so concurrent requests never share it.
 */
export interface RequestConnectionUpgrade {
  /**
   * Offers the handshake to a private application and joins the two connections when it accepts.
   *
   * Resolves `undefined` once they are joined: the connection then belongs to the application, and whatever response the
   * route returns is not sent. An application that declines answers with an ordinary response instead. `signal` bounds
   * the handshake only, never the joined connection.
   */
  connect(target: URL, headers: Headers, signal: AbortSignal): Promise<Response | undefined>;
}

const upgrades = new WeakMap<Request, RequestConnectionUpgrade>();

/** Attaches the upgrade a listener offers for this request; `undefined` leaves the request an ordinary one. */
export function setRequestConnectionUpgrade(request: Request, upgrade: RequestConnectionUpgrade | undefined): void {
  if (upgrade === undefined) upgrades.delete(request);
  else upgrades.set(request, upgrade);
}

/** The upgrade this request may use, or `undefined` for an ordinary request. */
export function requestConnectionUpgrade(request: Request): RequestConnectionUpgrade | undefined {
  return upgrades.get(request);
}
