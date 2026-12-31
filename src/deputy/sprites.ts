// Three actions with the work machine: checkpoint, fork, delete (SPEC §7, contracts/sprites.md).
// Here are the platform call over the unix socket, retries and errors. makeSprites takes the call as an argument.
import { request, type IncomingMessage } from "node:http";
import { text } from "node:stream/consumers";
import type { Sprites } from "../contract.ts";

export type PlatformAction =
  | { action: "checkpoint"; sprite: string; id: string }
  | { action: "fork"; sprite: string; checkpointId: string; name: string }
  | { action: "destroy"; sprite: string };

const FREE_PLAN_LIMIT = "the free plan allows at most three Sprites: delete one or retry in a minute";

/** A platform refusal. Its message and details do not go into the text: they can hold the organization name. */
export class PlatformError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(status === 402 && code === "free_plan_limit" ? FREE_PLAN_LIMIT : `${status} ${code}`);
    this.status = status;
    this.code = code;
  }
}

export type PlatformCall = (action: PlatformAction) => Promise<void>;

const SOCKET_PATH = "/.sprite/api.sock";
const TIMEOUT_MS = 60_000;

function errorCode(answer: string): string {
  try {
    const { error } = JSON.parse(answer) as { error?: { code?: unknown } };
    if (typeof error?.code === "string") return error.code;
  } catch {
    // not JSON or null: there is no code
  }
  return "unknown";
}

/** One request to the platform API from inside a Sprite (contracts/sprites.md, “Platform call”). */
export const platformCall = (socketPath = SOCKET_PATH): PlatformCall => async (action) => {
  const body =
    action.action === "checkpoint" ? { id: action.id }
    : action.action === "fork" ? { id: action.checkpointId, new_sprite_name: action.name }
    : undefined;
  const req = request({
    socketPath,
    method: "POST",
    path: `/v1/sprites/${encodeURIComponent(action.sprite)}/control/${action.action}`,
    ...(body && { headers: { "content-type": "application/json" } }),
  });
  const timer = setTimeout(
    () => req.destroy(new Error(`${action.action} ${action.sprite}: the platform did not answer in ${TIMEOUT_MS / 1000} s`)),
    TIMEOUT_MS,
  );
  try {
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      req.on("response", resolve).on("error", reject);
      req.end(body && JSON.stringify(body));
    });
    const answer = await text(res);
    const status = res.statusCode ?? 0;
    if (status < 200 || status > 299) throw new PlatformError(status, errorCode(answer));
  } finally {
    clearTimeout(timer);
  }
};

const RETRIES = 5;
const FIRST_PAUSE_MS = 1000; // then twice as long each time: 1, 2, 4, 8, 16 seconds
const KEPT = ["work", "deputy"];

const busy = ({ status, code }: PlatformError): boolean =>
  (status === 409 && code === "fork_source_busy") || status === 429 || (status === 503 && code === "storage_busy");

export function makeSprites(call: PlatformCall, sleep: (ms: number) => Promise<void>): Sprites {
  async function run(action: PlatformAction): Promise<void> {
    for (let retry = 0; ; retry++) {
      try {
        return await call(action);
      } catch (error) {
        if (!(error instanceof PlatformError)) throw error;
        // The checkpoint ID equals the decision ID: we created that checkpoint ourselves, the answer did not reach us.
        if (action.action === "checkpoint" && error.code === "checkpoint_already_exists") return;
        if (!busy(error)) throw error;
        if (retry === RETRIES) {
          throw new Error(`${action.action} ${action.sprite}: ${error.message}, ${RETRIES} retries did not help`, {
            cause: error,
          });
        }
        await sleep(FIRST_PAUSE_MS * 2 ** retry);
      }
    }
  }

  return {
    checkpoint: (sprite, id) => run({ action: "checkpoint", sprite, id }),
    fork: (sprite, checkpointId, name) => run({ action: "fork", sprite, checkpointId, name }),
    destroy: async (sprite) => {
      if (KEPT.includes(sprite)) throw new Error(`destroy ${sprite}: only forks can be deleted`);
      await run({ action: "destroy", sprite });
    },
  };
}
