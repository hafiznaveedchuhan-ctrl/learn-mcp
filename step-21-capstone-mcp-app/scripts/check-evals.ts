import { readFileSync } from "node:fs";
import { z } from "zod";
import { inputs } from "../src/rules.ts";
const cases = z
  .array(
    z.object({
      id: z.string(),
      role: z.enum(["Staff", "Manager"]),
      prompt: z.string().min(10),
      expected: z.string().min(10),
    }),
  )
  .length(25)
  .parse(JSON.parse(readFileSync("evals/prompts.json", "utf8")));
for (const [i, c] of cases.entries()) {
  if (
    c.id !== "E" + String(i + 1).padStart(2, "0") ||
    !Object.keys(inputs).some((key) => c.expected.includes(key))
  )
    throw Error("Check evaluation " + c.id);
}
console.log(
  "25 evaluation definitions checked. No model calls or live results.",
);
