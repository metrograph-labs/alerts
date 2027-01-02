/**
 * The program of the sounder of case 16 (`channel-faults.ts`). It stands for the command-line tool of a device on the
 * network: it sends one request to the address of its first argument. The exit code is 0 after a good answer, and 1
 * after each other outcome.
 */
const [address] = process.argv.slice(2);
process.exitCode = 1;
if (address !== undefined) {
  const answer = await fetch(address, { method: "POST" }).catch(() => undefined);
  if (answer?.ok === true) process.exitCode = 0;
}
