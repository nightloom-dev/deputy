// Заглушка из SPEC §5: запрещает всё со словом redis. Её целиком заменяет задача модуля decide.
import type { Decide } from "../contract.ts";

export const decide: Decide = async ({ tool, input }) => {
  const denied = /redis/i.test(JSON.stringify(input) ?? "");
  return {
    verdict: denied
      ? { kind: "deny", reason: "Заглушка: Redis нельзя. Выбери другой путь" }
      : { kind: "allow", reason: "Заглушка: можно" },
    summary: `Вызов ${tool}`,
    basis: "none",
    cardIds: [],
    needsOwner: false,
  };
};
