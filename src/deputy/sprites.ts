// Три действия с машиной work: чекпоинт, форк, удаление (SPEC §7, contracts/sprites.md).
// Здесь повторы и ошибки. Сам вызов платформы приходит аргументом: он пишется после проверки №3 (A-3).
import type { Sprites } from "../contract.ts";

export type PlatformAction =
  | { action: "checkpoint"; sprite: string; id: string }
  | { action: "fork"; sprite: string; checkpointId: string; name: string }
  | { action: "destroy"; sprite: string };

/** Отказ платформы. «Такой ID чекпоинта уже есть» вызов обязан отдать с кодом checkpoint_exists. */
export class PlatformError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(`${status} ${code}`);
    this.status = status;
    this.code = code;
  }
}

export type PlatformCall = (action: PlatformAction) => Promise<void>;

const RETRIES = 5;
const FIRST_PAUSE_MS = 1000; // дальше вдвое дольше: 1, 2, 4, 8, 16 секунд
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
        // ID чекпоинта равен ID решения: такой чекпоинт уже создали мы сами, ответ до нас не дошёл.
        if (action.action === "checkpoint" && error.code === "checkpoint_exists") return;
        if (!busy(error)) throw error;
        if (retry === RETRIES) {
          throw new Error(`${action.action} ${action.sprite}: ${error.message}, не помогли ${RETRIES} повторов`, {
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
      if (KEPT.includes(sprite)) throw new Error(`destroy ${sprite}: удалять можно только форки`);
      await run({ action: "destroy", sprite });
    },
  };
}
