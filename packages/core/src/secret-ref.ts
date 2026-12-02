/**
 * The references to the secrets of the instance, with no function.
 *
 * This module is a leaf: it imports nothing. `config.ts` re-exports these types.
 * Thus the check-ins and the opt-ins name a secret with no import cycle (AL-265).
 */

/** A reference to a secret: the name of a key in the secret store of the instance. */
export interface SecretRef {
  /** The name of the key, for example `PUSHOVER_USER_KEY`. */
  readonly secret: string;
}

/** A value of an address: the value itself, or a reference to a secret. */
export type AddressValue = string | SecretRef;

/** The secret store of the instance. It gives the value of a key, or `undefined` when it has no such key. */
export type SecretLookup = (name: string) => string | undefined;
