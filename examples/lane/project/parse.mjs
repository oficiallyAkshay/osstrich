// A tiny project: parse a port number.
export function parsePort(text) {
  const port = Number(text);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new RangeError('bad port');
  }
  return port;
}
