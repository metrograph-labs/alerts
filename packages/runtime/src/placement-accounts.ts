/**
 * The facts of the account of each cloud provider of the placement offers (`placement-ask.ts`). They are the
 * steps of the owner, the limit of the cost of a month and the narrowest key. Each fact comes from the public documentation of
 * the provider, with its address and the date of the read. This module holds no account, no key and no amount.
 */

/** The text that stands for the limit of cost of a month in a step or in a limit text. */
export const LIMIT_MARK = "{limit}";

/** One public page that gives a fact of an account. */
export interface AccountSource {
  /** The address of the page. */
  readonly url: string;
  /** The date of the read, as `YYYY-MM-DD`. */
  readonly read: string;
}

/** The facts of the account at one provider. */
export interface AccountFacts {
  /** The id of the provider, as in the offers. */
  readonly provider: string;
  /** The name of the provider for a person. */
  readonly name: string;
  /** The steps of the owner, in sequence. `LIMIT_MARK` stands for the limit of cost of a month. */
  readonly steps: readonly string[];
  /** The limit of the cost of a month. */
  readonly limit: {
    /** The provider stops the cost of the account at an amount. It is `false` when the provider only sends a message. */
    readonly hard: boolean;
    /** What holds the cost, and what it leaves open. */
    readonly text: string;
  };
  /** The narrowest key that the provider can make for the code of the host. */
  readonly key: {
    /** The key can have a part of the products or one resource group only. It is `false` when each key reaches the full account. */
    readonly narrow: boolean;
    /** The rights of the key. */
    readonly rights: readonly string[];
  };
  /** The pages that give these facts. */
  readonly sources: readonly AccountSource[];
}

const READ = "2027-01-01";

/** The facts of each provider whose offers `placement-plan.ts` reads. A test fails when a provider of the offers has no facts. */
export const ACCOUNT_FACTS: readonly AccountFacts[] = [
  {
    provider: "linode",
    name: "Linode (Akamai)",
    steps: [
      "Open an account at Linode, and turn on two-factor authentication. Do not add a service.",
      `Record the limit of ${LIMIT_MARK} USD a month in the spend entry of the private configuration. Linode has no such setting.`,
      "Make a personal access token with an expiry date. Give it the rights below, and `No Access` for each other product.",
      "Put the token in a file of the private folder. Put it in no message.",
    ],
    limit: {
      hard: false,
      text: "Linode bills a shared plan up to its monthly cap. The network transfer above the pool is billed on top, and no setting stops it.",
    },
    key: { narrow: true, rights: ["linodes:read_write", "firewall:read_write", "events:read_only"] },
    sources: [
      { url: "https://techdocs.akamai.com/cloud-computing/docs/understanding-how-billing-works", read: READ },
      { url: "https://techdocs.akamai.com/cloud-computing/docs/manage-personal-access-tokens", read: READ },
      { url: "https://techdocs.akamai.com/linode-api/reference/get-started", read: READ },
    ],
  },
  {
    provider: "vultr",
    name: "Vultr",
    steps: [
      "Open an account at Vultr, and turn on two-factor authentication. Do not add a service.",
      `Read the page \`Billing > Limits\`. Request a maximum monthly instance cost of ${LIMIT_MARK} USD or the nearest value.`,
      "Make an API key with an expiry date. Permit only the address of the computer that applies the code of the host.",
      "Put the key in a file of the private folder. Put it in no message.",
    ],
    limit: {
      hard: false,
      text: "Vultr has a maximum monthly instance cost for each account. The documentation does not tell that it also holds the cost of the network transfer.",
    },
    key: { narrow: false, rights: ["each product of the account, only from the permitted addresses"] },
    sources: [
      { url: "https://docs.vultr.com/platform/billing/manage-account-limits", read: READ },
      { url: "https://docs.vultr.com/support/platform/api/can-i-scope-api-keys-to-specific-products", read: READ },
      { url: "https://docs.vultr.com/platform/api/manage-api-access-control", read: READ },
    ],
  },
  {
    provider: "azure",
    name: "Microsoft Azure",
    steps: [
      "Open an account at Azure with one subscription, and turn on two-factor authentication. Do not add a service.",
      `Make a budget of ${LIMIT_MARK} USD a month on the subscription, with an alert at 50, 80 and 100 percent.`,
      "Make one resource group for the copy, and a service principal with an expiry date for its secret.",
      "Give the service principal a custom role with the rights below, on that resource group only.",
      "Put the secret in a file of the private folder. Put it in no message.",
    ],
    limit: { hard: false, text: "A budget of Azure only sends a message. The resources continue, and the cost grows with the hours and the transfer." },
    key: {
      narrow: true,
      rights: ["Microsoft.Compute/virtualMachines/* on one resource group", "Microsoft.Compute/disks/* on one resource group", "Microsoft.Network/* on one resource group"],
    },
    sources: [
      { url: "https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/tutorial-acm-create-budgets", read: READ },
      { url: "https://learn.microsoft.com/en-us/azure/role-based-access-control/custom-roles-powershell", read: READ },
      { url: "https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/compute", read: READ },
    ],
  },
];
