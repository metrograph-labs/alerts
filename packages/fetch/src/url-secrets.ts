/**
 * The secrets in the query of a URL. The URL of a feed comes from a catalog or from a person, so a key can be one of its parameters.
 */

import { isSecretName } from "@mark1russell7/text/redact";

/**
 * This function gives the value of each parameter in the query whose name is the name of a secret, for example `api_key`. It
 * gives the decoded value and the value as the URL has it, because a server can send back each of the two forms. The result
 * is the option `secrets` of the requester.
 */
export function secretsOfUrl(url: URL): readonly string[] {
  const secrets = new Set<string>();
  for (const pair of url.search.slice(1).split("&")) {
    for (const [name, value] of new URLSearchParams(pair)) {
      if (value === "" || !isSecretName(name)) continue;
      secrets.add(value);
      secrets.add(pair.slice(pair.indexOf("=") + 1));
    }
  }
  return [...secrets];
}
