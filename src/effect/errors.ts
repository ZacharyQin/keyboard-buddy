import { Data } from "effect";

export class KbRpcError extends Data.TaggedError("KbRpcError")<{
  readonly method: string;
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class KbSafetyContractError extends Data.TaggedError("KbSafetyContractError")<{
  readonly stage: string;
  readonly message: string;
}> {}

export function formatKbError(err: unknown): string {
  if (err instanceof KbRpcError || err instanceof KbSafetyContractError) {
    return err.message;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}
