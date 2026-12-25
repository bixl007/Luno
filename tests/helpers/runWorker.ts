// A server process of its own, for tests that kill one: reads a run as the events route does and works on it when nobody
// else does. Every request to a model goes to MODEL_URL, a server of the test, and nothing else can be asked.
import axios from "axios";

const post = axios.post.bind(axios);
axios.post = ((_url: string, body: unknown, config: object) => post(process.env.MODEL_URL!, body, { ...config, headers: {} })) as typeof axios.post;
axios.get = async () => { throw new Error("offline"); };

async function main(runId: string) {
  const { follow, work } = await import("@/lib/runs/deps");
  let working: Promise<void> | undefined;
  const onClaimable = () => { working ??= work(runId, Date.now()).finally(() => (working = undefined)); };
  for await (const { seq } of follow(runId, 0, { signal: new AbortController().signal, onClaimable })) process.stdout.write(`${seq}\n`);
  await working;
  process.exit(0);
}
void main(process.argv[2]);
