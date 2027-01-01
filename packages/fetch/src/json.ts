/** This function parses a body as JSON. A body that is not JSON gives `undefined`. */
export function jsonOf(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}
