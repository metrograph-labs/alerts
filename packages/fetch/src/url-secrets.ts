/**
 * The secrets of a request. `secretsOfUrl` finds the values in the query of a URL that can be keys. The URL of a feed comes from
 * a catalog or from a person, so it can have one. `withJsonForms` gives the forms of a secret in a JSON text.
 */

import { isSecretName } from "@mark1russell7/text/redact";

/**
 * The parts of a name that tell of a key, for example `subscription-key` or `appID`. `isSecretName` does not know each such
 * name. A mask of a value that is no key costs only a less clear message.
 */
const KEY_PART = /key|token|secret|pass|auth|sig|cred|app[-_]?id/i;

/**
 * This function gives the value of each parameter in the query whose name can be the name of a secret, for example `api_key`. It
 * gives the decoded value and the value as the URL has it, because a server can send back each of the two forms. The result
 * is the option `secrets` of the requester.
 */
export function secretsOfUrl(url: URL): readonly string[] {
  const secrets = new Set<string>();
  for (const pair of url.search.slice(1).split("&")) {
    for (const [name, value] of new URLSearchParams(pair)) {
      if (value === "" || !(isSecretName(name) || KEY_PART.test(name))) continue;
      secrets.add(value);
      secrets.add(pair.slice(pair.indexOf("=") + 1));
    }
  }
  return [...secrets];
}

/**
 * This function gives each secret and its forms in a JSON text. A JSON writer escapes the quote and the backslash. Some
 * writers escape the slash too, and some write `=`, `&`, `+`, `<`, `>` and the apostrophe as a `\u` escape.
 */
export function withJsonForms(secrets: readonly string[]): readonly string[] {
  const forms = secrets.flatMap((secret) => {
    const json = JSON.stringify(secret).slice(1, -1);
    const slashes = json.replaceAll("/", "\\/");
    const escaped = (text: string): string => text.replace(/[=&+<>']/g, (sign) => `\\u00${sign.charCodeAt(0).toString(16)}`);
    return [secret, json, slashes, escaped(json), escaped(slashes)];
  });
  return [...new Set(forms)];
}
